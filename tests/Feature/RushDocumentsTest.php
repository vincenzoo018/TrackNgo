<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\User;
use App\Services\Cart\CartMonitoringService;
use App\Services\Document\DocumentConfidentiality;
use App\Services\Document\DocumentService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * A document marked "Urgent / Rush" at filing carries is_rush wherever documents are listed, so every role's list
 * (and CART's monitoring) can give it a Rush tab, put it first and flag it. A confidential document's contents are
 * hidden from people outside it, the justification with them, but it still shows as rush.
 */
class RushDocumentsTest extends TestCase
{
    use RefreshDatabase;

    private User $engineer;
    private User $mayor;
    private DocumentType $type;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');

        foreach ([
            'engineer' => ['Department Head', "City Engineer's Office"],
            'mayor'    => ['Mayor', 'Office of the City Mayor'],
        ] as $key => [$roleName, $office]) {
            $role = Role::firstOrCreate(['role_name' => $roleName], ['position' => $roleName]);
            $department = Department::create(['department_name' => $office, 'code' => strtoupper($key), 'is_active' => true]);
            $this->{$key} = User::forceCreate([
                'first_name' => ucfirst($key), 'last_name' => 'Staff', 'email' => "{$key}@example.test", 'password' => Hash::make('password'),
                'role_id' => $role->role_id, 'department_id' => $department->department_id, 'is_active' => true,
            ]);
        }
        $this->type = DocumentType::create(['type_name' => 'Memorandum', 'arta_processing_days' => 5, 'is_active' => true]);
    }

    private function file(string $title, ?string $justification, string $classification = 'normal')
    {
        return app(DocumentService::class)->createDocument([
            'title' => $title, 'type_id' => $this->type->type_id, 'classification' => $classification,
            'urgency_justification' => $justification,
            'department_id' => $this->engineer->department_id, 'forward_to' => $this->mayor->department_id, 'forward_to_user' => $this->mayor->id,
            'route' => [['user_id' => $this->mayor->id, 'signs' => false]],
        ], UploadedFile::fake()->createWithContent('memo.pdf', '%PDF-1.4 memo'), $this->engineer);
    }

    public function test_rush_documents_are_flagged_wherever_they_are_listed(): void
    {
        $rush = $this->file('Typhoon relief request', 'Typhoon relief must go out today');
        $normal = $this->file('Supplies request', null);
        $blank = $this->file('Blank justification', '   ');

        $this->assertTrue($rush->toArray()['is_rush']);
        $this->assertFalse($normal->toArray()['is_rush']);
        $this->assertFalse($blank->toArray()['is_rush']);
        // The deadline is not shortened: rush only means priority
        $this->assertEquals($normal->arta_due_date, $rush->arta_due_date);

        $rows = app(CartMonitoringService::class)->rows()->keyBy('id');
        $this->assertTrue($rows[$rush->document_id]['is_rush']);
        $this->assertFalse($rows[$normal->document_id]['is_rush']);
    }

    public function test_a_hidden_confidential_document_still_shows_as_rush_without_its_justification(): void
    {
        $doc = $this->file('Disciplinary case', 'Hearing is tomorrow', 'Confidential');

        $hidden = app(DocumentConfidentiality::class)->redact($doc->toArray());

        $this->assertTrue($hidden['is_rush']);
        $this->assertNull($hidden['urgency_justification']);
        $this->assertNotSame('Disciplinary case', $hidden['title']);
    }
}
